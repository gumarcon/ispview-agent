# ISPView Agent

Agente de coleta de dados para o ISPView. Roda dentro da rede do provedor, lê o banco MySQL do IXC e envia os dados para a plataforma ISPView diariamente.

```
Máquina do provedor (Windows/Linux)
  └── lê MySQL do IXC (rede local)
  └── envia dados via HTTPS → ISPView
```

---

## Pré-requisitos

- **Node.js 20 LTS** — [nodejs.org](https://nodejs.org)
- **npm** (já vem com o Node)
- **Token de acesso** — fornecido pelo ISPView após aprovação do cadastro

---

## Instalação (Windows)

### 1. Instalar o Node.js

Baixe e instale o **Node.js 20 LTS** em [nodejs.org](https://nodejs.org).  
Durante a instalação, marque a opção **"Add to PATH"**.

Verifique a instalação abrindo o PowerShell e rodando:
```powershell
node -v
npm -v
```

### 2. Baixar o agente

```powershell
# Instalar o Git se não tiver: https://git-scm.com
git clone https://github.com/gumarcon/ispview-agent.git
cd ispview-agent
npm install
```

### 3. Configurar

Copie o arquivo de exemplo e preencha com os dados do seu provedor:

```powershell
copy .env.example .env
notepad .env
```

Preencha os valores:

```env
AGENT_TOKEN=ok_seuprovedor_xxxxxxxxxxxxxxxx   # Token fornecido pelo ISPView
API_BASE_URL=https://api.ispview.com.br

AGENT_MYSQL_HOST=192.168.1.100   # IP do servidor do IXC na rede local
AGENT_MYSQL_PORT=3306
AGENT_MYSQL_USER=usuario
AGENT_MYSQL_PASSWORD=senha
AGENT_MYSQL_DATABASE=nome_do_banco
```

### 4. Testar

```powershell
npm start
```

Se os dados aparecerem no painel do ISPView, está funcionando.

---

## Executar automaticamente todo dia

### Opção A — pm2 (recomendado)

O pm2 mantém o agente rodando em segundo plano e o reinicia automaticamente quando o Windows iniciar.

```powershell
npm install -g pm2 pm2-windows-startup

# Dentro da pasta ispview-agent:
pm2 start --name ispview-agent npx -- tsx src/cron.ts
pm2 save
pm2-windows-startup install
```

O agente roda automaticamente todo dia às **05:00 (horário de Brasília)**.

Ver logs em tempo real:
```powershell
pm2 logs ispview-agent
```

Ver status:
```powershell
pm2 status
```

### Opção B — Agendador de Tarefas do Windows

Se preferir não instalar o pm2:

1. Abra **Agendador de Tarefas** (pesquise no menu Iniciar)
2. Clique em **Criar Tarefa Básica**
3. Configure:
   - **Nome:** ISPView Agent
   - **Gatilho:** Diário às 05:00
   - **Ação:** Iniciar um programa
     - Programa: `C:\caminho\para\node.exe`  
       *(rode `where node` no PowerShell para ver o caminho)*
     - Argumentos: `node_modules\.bin\tsx src\cron.ts`
     - Iniciar em: `C:\caminho\para\ispview-agent`
4. Marque **"Executar mesmo que o usuário não esteja conectado"**

---

## Atualizar

Quando houver uma nova versão:

```powershell
cd ispview-agent
git pull
npm install
pm2 restart ispview-agent  # se estiver usando pm2
```

---

## Logs

Os logs ficam na pasta `logs/` dentro do diretório do agente.  
São rotacionados automaticamente — ficam disponíveis por 14 dias.

---

## Suporte

Dúvidas ou problemas: entre em contato com o suporte ISPView.
